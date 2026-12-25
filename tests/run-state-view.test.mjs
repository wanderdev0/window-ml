// The Run state panel's view (src/sidebar/run-state-view.tsx), drawn in jsdom from a fixed DUMP_RUN_STATE answer: how a
// member is NAMED (the model's own path, or `inspector.`), what its tooltip says, which chips it carries, when the panel
// says the session holds nothing live, and what a folded group counts. The e2e (chat-page.spec.mjs) covers the same
// panel against a real worker; this enumerates the cases a real run is too slow or too rare to stage.
import { test, before, afterEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
const require_ = createRequire(import.meta.url);

let h, render, act, V, ui, doc, win;
let answer = null;
before(async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div><div id='tip'></div></body></html>", { pretendToBeVisual: true, url: "https://extension.test/" });
    win = dom.window;
    for (const k of ["window", "document", "Node", "HTMLElement", "MutationObserver", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"]) globalThis[k] = k === "window" ? win : win[k];
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText: async () => {} }, platform: "Test" } });
    globalThis.chrome = {
        runtime: { sendMessage: (_msg, cb) => cb(answer), lastError: undefined },
        storage: { local: { get: (_k, cb) => cb({}), set: () => {} } },
    };
    doc = win.document;
    ({ h, render } = require_("preact"));
    ({ act } = require_("preact/test-utils"));
    V = await import("../src/sidebar/run-state-view.tsx");
    ui = await import("../src/sidebar/ui-kit.tsx");
});
// The view polls on an interval: unmount after every test, or the runner never exits.
afterEach(() => { act(() => render(null, doc.getElementById("root"))); V.consoleEntries.value = []; });

const member = (id, over = {}) => ({ id, realm: "worker", scope: "run", audience: "model", lostOn: ["worker-eviction"], describe: `${id} holds things`, ...over });
const entry = (m, value, over = {}) => ({ ...m, value, ...over });
/** Draw the view for run `r1` against this dump, and wait for its first read to land. */
async function show(dump, run = "r1") {
    answer = { data: { ts: 0, ...dump } };
    const host = doc.getElementById("root");
    // A fresh mount each time: the view reads on mount and on its timer, so a re-render with the same run keeps the
    // answer it already has.
    act(() => render(null, host));
    await act(async () => { render(h(V.RunStateView, { run }), host); });
    return host;
}
const row = (host, id) => host.querySelector(`[data-member="${id}"]`);
/** The tooltip a member's name would show, rendered on its own so its rows can be read. */
function tipOf(host, id) {
    const key = row(host, id).querySelector(".rstate-key");
    key.dispatchEvent(new win.PointerEvent("pointermove", { bubbles: true, clientX: 5, clientY: 5 }));
    const node = ui.cursorTip.value?.node;
    const out = doc.getElementById("tip");
    render(node ?? null, out);
    const facts = Object.fromEntries([...out.querySelectorAll(".rc-tip-line")].map((l) => [l.firstElementChild.textContent, l.lastElementChild.textContent]));
    render(null, out);
    return facts;
}

// --- names: the expression that reaches a member ---

test("a member the model reads is named by its ml.current path; any other by `inspector.` and its id, the root dimmed", async () => {
    const exposed = member("run.messages", { exposedAs: "ml.current.messages" });
    const notYet = member("run.pointers"), mine = member("run.mailbox", { audience: "human" });
    const host = await show({ members: [exposed, notYet, mine], entries: [entry(exposed, [1]), entry(notYet, []), entry(mine, [])] });
    assert.equal(row(host, "run.messages").querySelector(".rstate-key").textContent, "ml.current.messages:");
    assert.equal(row(host, "run.messages").querySelector(".rstate-root"), null, "nothing dimmed: it is the model's path");
    assert.equal(row(host, "run.pointers").querySelector(".rstate-key").textContent, "inspector.run.pointers:");
    assert.equal(row(host, "run.pointers").querySelector(".rstate-root").textContent, "inspector.");
    assert.equal(V.memberPath(exposed), "ml.current.messages");
    assert.equal(V.memberPath(mine), "inspector.run.mailbox");
});

test("the tooltip says who reads it, how long it lives, what holds it, what loses it, and its path", async () => {
    const exposed = member("run.messages", { exposedAs: "ml.current.messages", scope: "session" });
    const notYet = member("run.pointers", { realm: "page", lostOn: ["navigation", "turn-end"] });
    const mine = member("grants.call", { audience: "human", lostOn: [] });
    const host = await show({ members: [exposed, notYet, mine], entries: [] });
    assert.deepEqual(tipOf(host, "run.messages"), { "read by": "the model", "lives for": "this session, every turn", "held by": "the service worker",
        "lost when": "the service worker stops (after ~30 s idle)", path: "ml.current.messages" });
    const p = tipOf(host, "run.pointers");
    assert.equal(p["read by"], "meant for the model, not yet");
    assert.equal(p["held by"], "the page");
    assert.equal(p["lost when"], "the tab navigates, or the turn ends");
    assert.equal(tipOf(host, "grants.call")["lost when"], "kept in storage");
    assert.equal(tipOf(host, "grants.call")["read by"], "only you");
});

test("the tooltip's sentence is markdown: a backticked name is code, not backticks", async () => {
    const m = member("run.pointers", { describe: "The run's `@tool:` values." });
    const host = await show({ members: [m], entries: [] });
    row(host, "run.pointers").querySelector(".rstate-key").dispatchEvent(new win.PointerEvent("pointermove", { bubbles: true, clientX: 5, clientY: 5 }));
    const out = doc.getElementById("tip");
    render(ui.cursorTip.value.node, out);
    const desc = out.querySelector(".rstate-tip-desc");
    assert.equal(desc.querySelector("code")?.textContent, "@tool:");
    assert.doesNotMatch(desc.textContent, /`/);
    render(null, out);
});

// --- chips: a decision is marked, a gap is not, and the page's word says so ---

test("chips: \"you only\" for the person's own, none for a model member, \"from the page\" when the member OR its entry is the page's", async () => {
    const mine = member("run.mailbox", { audience: "human" }), model = member("run.init");
    const pageMember = member("run.answer", { realm: "page" }), workerIdPageEntry = member("run.messages");
    const host = await show({
        members: [mine, model, pageMember, workerIdPageEntry],
        entries: [entry(model, {}), entry(workerIdPageEntry, [], { realm: "page" })],
    });
    const chips = (id) => [...row(host, id).querySelectorAll(".rstate-aud")].map((c) => c.textContent);
    assert.deepEqual(chips("run.mailbox"), ["you only"]);
    assert.deepEqual(chips("run.init"), []);
    assert.deepEqual(chips("run.answer"), ["from the page"], "a page member, even holding nothing");
    assert.deepEqual(chips("run.messages"), ["from the page"], "a worker member the page answered for (a page-hosted run)");
});

// --- the sentence for a session this browser holds nothing live for ---

test("nothing live: only in-memory state counts, never the stored log or the name, and a page that could not be asked is its own message", async () => {
    const title = member("session.title", { scope: "session" });
    const log = member("run.log", { audience: "human", lostOn: ["browser-restart"] });
    const init = member("run.init");
    const ms = [title, log, init];
    const idle = async (dump) => !!(await show({ members: ms, ...dump })).querySelector(".rstate-idle");
    assert.equal(await idle({ entries: [] }), true, "nothing at all");
    assert.equal(await idle({ entries: [entry(title, { title: "t" })] }), true, "only its name");
    assert.equal(await idle({ entries: [entry(log, [{ kind: "pinned" }])] }), true, "only its execution log, which outlives the run on purpose");
    assert.equal(await idle({ entries: [entry(title, {}), entry(log, [])] }), true, "both, and still nothing live");
    assert.equal(await idle({ entries: [entry(init, {})] }), false, "one in-memory member and it is live");
    assert.equal(await idle({ entries: [], pageError: "the run's tab is closed" }), false, "the page's own message instead");
    const host = await show({ members: ms, entries: [], pageError: "the run's tab is closed" });
    assert.match(host.textContent, /not shown: the run's tab is closed\./);
});

test("with nothing open the panel says so, and asks the worker for no run", async () => {
    const sent = [];
    const was = chrome.runtime.sendMessage;
    chrome.runtime.sendMessage = (msg, cb) => { sent.push(msg.payload); cb({ data: { ts: 0, members: [], entries: [] } }); };
    try {
        const host = doc.getElementById("root");
        await act(async () => { render(h(V.RunStateView, { run: null }), host); });
        assert.match(host.textContent, /Open a session to see what its run holds/);
        assert.deepEqual(sent, [{ watches: [] }], "ONE read on mount, naming no run");
    } finally { chrome.runtime.sendMessage = was; }
});

// --- groups ---

test("a folded group counts its members and how many hold something, and draws none of them", async () => {
    const a = member("grants.call"), b = member("grants.fetch"), c = member("grants.turn"), r = member("run.init");
    const host = await show({ members: [a, b, c, r], entries: [entry(b, {}), entry(c, {}), entry(r, {})] });
    const grants = host.querySelector('[data-group="grants"]');
    await act(async () => { grants.querySelector(".rstate-group-head").click(); });
    assert.equal(grants.querySelector(".rstate-count").textContent, "3 members · 2 holding something");
    assert.equal(grants.querySelectorAll(".rstate-member").length, 0);
    assert.equal(host.querySelectorAll('[data-group="run"] .rstate-member').length, 1, "another group is untouched");
    await act(async () => { grants.querySelector(".rstate-group-head").click(); });
    assert.equal(grants.querySelectorAll(".rstate-member").length, 3);
    assert.equal(grants.querySelector(".rstate-count"), null);
});

// --- one column of names ---

test("every member's name starts in the same column: an empty one keeps the chevron's width blank", async () => {
    const a = member("run.init"), b = member("run.model"), c = member("run.sub");
    const host = await show({ members: [a, b, c], entries: [entry(a, { task: "x" }), entry(c, 3)] });
    for (const id of ["run.init", "run.model", "run.sub"]) {
        const first = row(host, id).querySelector(".jt-row").firstElementChild;
        assert.ok(first.classList.contains("tri"), `${id} opens with a chevron or its blank`);
    }
    assert.ok(row(host, "run.model").querySelector(".jt-tri-space"), "empty: blank");
    assert.ok(row(host, "run.sub").querySelector(".jt-tri-space"), "a single value: blank");
    assert.equal(row(host, "run.init").querySelector(".jt-tri-space"), null, "a branch: its real chevron");
});

// --- watches: pinned expressions, evaluated by the worker with each read ---

/** Answer each read as the worker would: the dump, plus a result for every watch the panel sent. */
function withWatches(dump, results) {
    const sent = [];
    chrome.runtime.sendMessage = (msg, cb) => {
        sent.push(msg.payload);
        cb({ data: { ts: 0, ...dump, watches: (msg.payload.watches ?? []).map((w) => results[w] ?? { expr: w, nodes: [] }) } });
    };
    return sent;
}
const watchRow = (host, expr) => host.querySelector(`[data-watch="${CSS.escape(expr)}"]`);
globalThis.CSS ??= { escape: (s) => s.replace(/["\\]/g, "\\$&") };

test("a watch typed in is sent with the next read at once, and drawn by what it matched: one value, nothing, or a refusal", async () => {
    V.watches.value = [];
    const init = member("run.init");
    const sent = withWatches({ members: [init], entries: [entry(init, { task: "count" })] }, {
        "inspector.run.init.task": { expr: "inspector.run.init.task", nodes: [{ path: "$['inspector']['run']['init']['task']", value: "count" }] },
        "inspector.run.nope": { expr: "inspector.run.nope", nodes: [] },
        "run.init": { expr: "run.init", error: "a watch starts at inspector. or ml.current." },
    });
    const host = await show({ members: [init], entries: [] });
    const input = host.querySelector(".rstate-watch-input");
    for (const w of ["inspector.run.init.task", "inspector.run.nope", "run.init", "inspector.run.init.task"]) {
        await act(async () => { input.value = w; input.dispatchEvent(new win.Event("input", { bubbles: true })); });
        await act(async () => { input.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    }
    assert.deepEqual(V.watches.value, ["inspector.run.init.task", "inspector.run.nope", "run.init"], "a watch already there is not added twice");
    assert.deepEqual(sent.at(-1).watches, V.watches.value, "the latest read carried the whole list");
    assert.match(watchRow(host, "inspector.run.init.task").textContent, /inspector\.run\.init\.task:"count"/);
    assert.match(watchRow(host, "inspector.run.nope").textContent, /no match/);
    assert.match(watchRow(host, "run.init").querySelector(".rstate-watch-err").textContent, /starts at inspector/);
    assert.equal(input.value, "", "the line clears for the next one");
});

test("a watch's ✕ stops watching it, and the list is kept on this device", async () => {
    V.watches.value = ["inspector.a", "inspector.b"];
    const stored = [];
    const was = chrome.storage.local.set;
    chrome.storage.local.set = (o) => stored.push(o);
    try {
        withWatches({ members: [], entries: [] }, {});
        const host = await show({ members: [], entries: [] });
        await act(async () => { watchRow(host, "inspector.a").querySelector(".rstate-unwatch").click(); });
        assert.deepEqual(V.watches.value, ["inspector.b"]);
        assert.deepEqual(stored.at(-1), { ml_runstate_watches: ["inspector.b"] });
        assert.equal(watchRow(host, "inspector.a"), null);
    } finally { chrome.storage.local.set = was; }
});

test("\"Watch this\" on any row of a member watches that row's path", async () => {
    V.watches.value = [];
    const init = member("run.init");
    withWatches({ members: [init], entries: [entry(init, { task: "count", tools: ["exec"] })] }, {});
    const host = await show({ members: [init], entries: [entry(init, { task: "count", tools: ["exec"] })] });
    const first = row(host, "run.init").querySelector(".jt-row");
    first.dispatchEvent(new win.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    assert.deepEqual(ui.ctxMenu.value.items.map((i) => i.label), ["Copy value", "Copy path", "Watch this"]);
    await act(async () => { ui.ctxMenu.value.items.find((i) => i.label === "Watch this").run(); });
    assert.deepEqual(V.watches.value, ["inspector.run.init"]);
    ui.ctxMenu.value = null;
});

test("a JS watch is drawn by its value: a plain path's rows offer \"Watch this\", a computed value's rows only copy", async () => {
    V.watches.value = ["inspector.run.init", "inspector.run.init.tools.length", "inspector.gone"];
    withWatches({ members: [], entries: [] }, {
        "inspector.run.init": { expr: "inspector.run.init", value: { task: "count" }, at: "inspector.run.init" },
        "inspector.run.init.tools.length": { expr: "inspector.run.init.tools.length", value: 2 },
        "inspector.gone": { expr: "inspector.gone", value: undefined },
    });
    const host = await show({ members: [], entries: [] });
    assert.match(watchRow(host, "inspector.run.init.tools.length").textContent, /:2/);
    assert.match(watchRow(host, "inspector.gone").textContent, /undefined/);
    const menuOf = (expr) => {
        watchRow(host, expr).querySelector(".jt-row").dispatchEvent(new win.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
        const items = ui.ctxMenu.value?.items.map((i) => i.label) ?? null;
        ui.ctxMenu.value = null;
        return items;
    };
    assert.deepEqual(menuOf("inspector.run.init"), ["Copy value", "Copy path", "Watch this"]);
    assert.equal(menuOf("inspector.run.init.tools.length"), null, "no path to name, so no path menu");
});

// --- completion in the watch input: over the shape the worker sends with each read ---

const SHAPE = { t: "object", keys: { inspector: { t: "object", keys: { run: { t: "object", keys: {
    init: { t: "object", keys: { task: { t: "string" }, tools: { t: "array", n: 2, item: { t: "string" } } } } } } } } } };
async function typeInto(input, v) {
    await act(async () => { input.value = v; input.setSelectionRange(v.length, v.length); input.dispatchEvent(new win.Event("input", { bubbles: true })); });
}
const key = (input, k) => act(async () => { input.dispatchEvent(new win.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })); });
const offered = (host) => [...host.querySelectorAll(".rstate-complete-row")].map((r) => r.querySelector(".rstate-complete-label").textContent);
const hotRow = (host) => host.querySelector('.rstate-complete-row[aria-selected="true"] .rstate-complete-label')?.textContent ?? null;

test("typing a chain lists what may follow it, with what each holds; Tab takes the highlighted one", async () => {
    V.watches.value = [];
    withWatches({ members: [], entries: [], shape: SHAPE }, {});
    const host = await show({ members: [], entries: [], shape: SHAPE });
    const input = host.querySelector(".rstate-watch-input");
    await typeInto(input, "inspector.run.init.");
    assert.deepEqual(offered(host), ["task", "tools"]);
    assert.equal(host.querySelector(".rstate-complete-row:nth-child(2) .rstate-complete-detail").textContent, "[2]");
    assert.equal(input.getAttribute("aria-expanded"), "true");
    assert.equal(hotRow(host), "task", "the first row is highlighted");
    await key(input, "Tab");
    assert.equal(input.value, "inspector.run.init.task");
    assert.deepEqual(offered(host), [], "a name typed in full has nothing more after it");
    assert.deepEqual(V.watches.value, [], "taking a completion does not add the watch");
});

test("the arrows move the highlight and Enter then takes it; Enter without the arrows adds the watch as typed", async () => {
    V.watches.value = [];
    withWatches({ members: [], entries: [], shape: SHAPE }, {});
    const host = await show({ members: [], entries: [], shape: SHAPE });
    const input = host.querySelector(".rstate-watch-input");
    await typeInto(input, "inspector.run.init.t");
    await key(input, "ArrowDown");
    assert.equal(hotRow(host), "tools");
    await key(input, "ArrowDown");
    assert.equal(hotRow(host), "task", "it wraps");
    await key(input, "ArrowUp");
    await key(input, "Enter");
    assert.equal(input.value, "inspector.run.init.tools");
    assert.deepEqual(V.watches.value, []);
    await typeInto(input, "inspector.run.init.tools.j");
    assert.deepEqual(offered(host), ["join"]);
    await key(input, "Enter");
    assert.deepEqual(V.watches.value, ["inspector.run.init.tools.j"], "the list did not take Enter from a person who never went into it");
});

test("a method is taken with its parenthesis open; Escape shuts the list first and clears the line second", async () => {
    V.watches.value = [];
    withWatches({ members: [], entries: [], shape: SHAPE }, {});
    const host = await show({ members: [], entries: [], shape: SHAPE });
    const input = host.querySelector(".rstate-watch-input");
    await typeInto(input, "inspector.run.init.tools.fil");
    assert.deepEqual(offered(host), ["filter"]);
    await key(input, "Tab");
    assert.equal(input.value, "inspector.run.init.tools.filter(");
    await typeInto(input, "inspector.run.init.");
    await key(input, "Escape");
    assert.deepEqual(offered(host), []);
    assert.equal(input.value, "inspector.run.init.", "the first Escape only shut the list");
    await key(input, "Escape");
    assert.equal(input.value, "");
});

test("a row is taken by pointer, before the input's blur can shut the list", async () => {
    V.watches.value = [];
    withWatches({ members: [], entries: [], shape: SHAPE }, {});
    const host = await show({ members: [], entries: [], shape: SHAPE });
    const input = host.querySelector(".rstate-watch-input");
    await typeInto(input, "inspector.");
    await act(async () => { host.querySelector(".rstate-complete-row").dispatchEvent(new win.PointerEvent("pointerdown", { bubbles: true, cancelable: true })); });
    assert.equal(input.value, "inspector.run");
});

// --- sharing a watch with the model ---

test("the eye shares a watch with the model and stops sharing it; the list is kept beside the watches", async () => {
    V.watches.value = ["ml.current.run.step"];
    V.shared.value = [];
    const stored = [];
    const was = chrome.storage.local.set;
    chrome.storage.local.set = (o) => stored.push(o);
    try {
        withWatches({ members: [], entries: [] }, {});
        const host = await show({ members: [], entries: [] });
        const eye = () => watchRow(host, "ml.current.run.step").querySelector(".rstate-share");
        assert.equal(eye().getAttribute("aria-pressed"), "false");
        const click = () => act(async () => { eye().click(); await new Promise((r) => setTimeout(r, 0)); });   // it lands once the worker has said it may
        await click();
        assert.deepEqual(V.shared.value, ["ml.current.run.step"]);
        assert.deepEqual(stored.at(-1), { ml_runstate_shared: ["ml.current.run.step"] });
        assert.equal(eye().getAttribute("aria-pressed"), "true");
        assert.match(eye().className, /\bon\b/);
        await click();
        assert.deepEqual(V.shared.value, []);
    } finally { chrome.storage.local.set = was; }
});

test("two watches shared before the worker answers the first are both shared", async () => {
    V.watches.value = ["ml.current.run.step", "ml.current.run.task"];
    V.shared.value = [];
    V.toggleShared("ml.current.run.step");
    V.toggleShared("ml.current.run.task");
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(V.shared.value, ["ml.current.run.step", "ml.current.run.task"]);
    V.shared.value = [];
});

test("a watch over inspector. cannot be shared, and its eye says why; removing a shared watch stops sharing it", async () => {
    V.watches.value = ["inspector.grants.turn", "ml.current.run.step"];
    V.shared.value = ["ml.current.run.step"];
    withWatches({ members: [], entries: [] }, {});
    const host = await show({ members: [], entries: [] });
    const eye = watchRow(host, "inspector.grants.turn").querySelector(".rstate-share");
    assert.equal(eye.disabled, true);
    V.toggleShared("inspector.grants.turn");
    assert.deepEqual(V.shared.value, ["ml.current.run.step"], "nor by calling the toggle directly");
    await act(async () => { watchRow(host, "ml.current.run.step").querySelector(".rstate-unwatch").click(); });
    assert.deepEqual(V.shared.value, []);
});

test("no more than MAX_SHARED_WATCHES are shared: past it the other eyes are disabled", async () => {
    const { MAX_SHARED_WATCHES } = await import("../src/state-watch.ts");
    const all = Array.from({ length: MAX_SHARED_WATCHES + 1 }, (_, i) => `ml.current.run.step + ${i}`);
    V.watches.value = all;
    V.shared.value = all.slice(0, MAX_SHARED_WATCHES);
    withWatches({ members: [], entries: [] }, {});
    const host = await show({ members: [], entries: [] });
    assert.equal(watchRow(host, all.at(-1)).querySelector(".rstate-share").disabled, true);
    assert.equal(watchRow(host, all[0]).querySelector(".rstate-share").disabled, false, "a shared one can still be unshared");
    V.toggleShared(all.at(-1));
    assert.equal(V.shared.value.length, MAX_SHARED_WATCHES);
});

// --- the note on a shared watch ---

test("a shared watch has a note line, saved on Enter and kept beside the watches; an unshared one has none", async () => {
    V.watches.value = ["ml.current.run.step", "ml.current.messages.length"];
    V.shared.value = ["ml.current.run.step"];
    V.notes.value = {};
    const stored = [];
    const was = chrome.storage.local.set;
    chrome.storage.local.set = (o) => stored.push(o);
    try {
        withWatches({ members: [], entries: [] }, {});
        const host = await show({ members: [], entries: [] });
        const line = (e) => host.querySelector(`[data-note-for="${CSS.escape(e)}"]`);
        assert.ok(line("ml.current.run.step"));
        assert.equal(line("ml.current.messages.length"), null, "not shared: nothing to say to the model");
        const input = line("ml.current.run.step").querySelector("input");
        await act(async () => { input.value = "  is it climbing?  "; input.dispatchEvent(new win.Event("input", { bubbles: true })); });
        await act(async () => { input.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
        assert.deepEqual({ ...V.notes.value }, { "ml.current.run.step": "is it climbing?" });
        assert.deepEqual(stored.at(-1), { ml_runstate_watch_notes: { "ml.current.run.step": "is it climbing?" } });
        // Removing the watch takes its note with it.
        await act(async () => { watchRow(host, "ml.current.run.step").querySelector(".rstate-unwatch").click(); });
        assert.deepEqual({ ...V.notes.value }, {});
    } finally { chrome.storage.local.set = was; }
});

// --- the console: the same language as a program, run once on Enter ---

/** Answer reads as the worker would, and a console entry with `answers[code]`; returns what each console send carried. */
function withConsole(dump, answers) {
    const sent = [];
    chrome.runtime.sendMessage = (msg, cb) => {
        if (msg.payload.console === undefined) return cb({ data: { ts: 0, ...dump } });
        sent.push(msg.payload);
        cb({ data: { ts: 0, ...dump, console: answers[msg.payload.console] ?? { expr: msg.payload.console, value: undefined } } });
    };
    return sent;
}
/** The console's input: the bench's code editor, which draws its textarea until the CodeMirror bundle lands (never, here). */
const consoleInput = (host) => host.querySelector(".rstate-code textarea");
async function typeRun(host, code) {
    const input = consoleInput(host);
    await act(async () => { input.value = code; input.dispatchEvent(new win.Event("input", { bubbles: true })); });
    await act(async () => { input.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
}

test("Enter runs the line once against this run, and the entry shows what it printed and what it answered", async () => {
    V.consoleEntries.value = [];
    V.watches.value = [];
    const sent = withConsole({ members: [], entries: [] }, {
        "inspector.run.init.tools.length": { expr: "inspector.run.init.tools.length", value: 2 },
        "for (const t of x) console.log(t)": { expr: "for (const t of x) console.log(t)", logs: ["exec", "look"] },
        "inspector.n = 1": { expr: "inspector.n = 1", error: "can only assign to an object or array you built", logs: ["before"] },
    });
    const host = await show({ members: [], entries: [] });
    for (const c of ["inspector.run.init.tools.length", "for (const t of x) console.log(t)", "inspector.n = 1", "   "]) await typeRun(host, c);
    assert.deepEqual(sent, [
        { run: "r1", console: "inspector.run.init.tools.length" },
        { run: "r1", console: "for (const t of x) console.log(t)" },
        { run: "r1", console: "inspector.n = 1" },
    ], "one send per entry, no watches with it, and a blank line is not sent");
    const entries = [...host.querySelectorAll(".rstate-console-entry")];
    assert.equal(entries.length, 3);
    assert.equal(entries[0].querySelector(".rstate-console-text").textContent, "inspector.run.init.tools.length");
    assert.match(entries[0].textContent, /‹\s*2/);
    assert.deepEqual([...entries[1].querySelectorAll(".rstate-console-log")].map((l) => l.textContent), ["exec", "look"]);
    assert.match(entries[1].textContent, /undefined/, "a loop answers undefined, as JavaScript does");
    assert.equal(entries[2].querySelector(".rstate-console-log").textContent, "before", "what it printed before it threw");
    assert.match(entries[2].querySelector(".rstate-watch-err").textContent, /only assign/);
    assert.equal(consoleInput(host).value, "", "the line is cleared for the next one");
});

test("the arrows recall what was typed, newest first, and back down to an empty line; history is kept on this device", async () => {
    V.consoleEntries.value = [];
    V.consoleHistory.value = [];
    const stored = [];
    const was = chrome.storage.local.set;
    chrome.storage.local.set = (o) => stored.push(o);
    try {
        withConsole({ members: [], entries: [] }, {});
        const host = await show({ members: [], entries: [] });
        for (const c of ["a.b", "c.d", "a.b"]) await typeRun(host, c);
        assert.deepEqual([...V.consoleHistory.value], ["c.d", "a.b"], "a repeat moves to the end rather than appearing twice");
        assert.deepEqual(stored.at(-1), { ml_runstate_console: ["c.d", "a.b"] });
        const input = consoleInput(host);
        const key = async (k) => { await act(async () => { input.dispatchEvent(new win.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })); }); return input.value; };
        assert.equal(await key("ArrowUp"), "a.b");
        assert.equal(await key("ArrowUp"), "c.d");
        assert.equal(await key("ArrowUp"), "c.d", "the oldest stays put");
        assert.equal(await key("ArrowDown"), "a.b");
        assert.equal(await key("ArrowDown"), "");
        assert.equal(await key("ArrowDown"), "", "past the newest is the empty line");
    } finally { chrome.storage.local.set = was; }
});

test("each run shows its own entries; an entry can be pinned as a watch, and clear empties this run's only", async () => {
    V.watches.value = [];
    V.consoleEntries.value = [{ run: "r1", code: "inspector.x", r: { expr: "inspector.x", value: 1 } }, { run: "r2", code: "inspector.y", r: { expr: "inspector.y", value: 2 } }];
    withConsole({ members: [], entries: [] }, {});
    const host = await show({ members: [], entries: [] });
    const texts = () => [...host.querySelectorAll(".rstate-console-text")].map((t) => t.textContent);
    assert.deepEqual(texts(), ["inspector.x"]);
    await act(async () => { host.querySelector('.rstate-console-entry button[aria-label="Watch inspector.x"]').click(); });
    assert.deepEqual(V.watches.value, ["inspector.x"]);
    assert.equal(host.querySelector('.rstate-console-entry button[aria-label="Watch inspector.x"]'), null, "already watched: no pin");
    await act(async () => { host.querySelector(".rstate-console-clear").click(); });
    assert.deepEqual(texts(), []);
    assert.deepEqual(V.consoleEntries.value.map((e) => e.run), ["r2"], "another run's entries are left alone");
});

test("the console input is the bench's code editor, not a one-line input; its completion is CodeMirror's (run-state-console-editor.test.mjs)", async () => {
    withConsole({ members: [], entries: [], shape: SHAPE }, {});
    const host = await show({ members: [], entries: [], shape: SHAPE });
    assert.ok(host.querySelector(".rstate-code.ced"), "the bench's `CodeEditor` frame");
    assert.equal(host.querySelector(".rstate-console-input"), null);
    assert.equal(host.querySelector(".rstate-console-add"), null);
});

// --- the layout: the Python bench's, the console's editor over a divider over two tabs ---

const tabs = (host) => [...host.querySelectorAll(".bench-tabs .bench-tab")];
const picked = (host) => tabs(host).filter((t) => t.getAttribute("aria-selected") === "true").map((t) => t.textContent);
const clickTab = (host, name) => act(async () => { tabs(host).find((t) => t.textContent === name).click(); });

test("layout: the console's editor on top, the bench's divider, then the bench's tab strip with entries and state", async () => {
    withConsole({ members: [], entries: [] }, {});
    const host = await show({ members: [], entries: [] });
    const split = host.querySelector(".rstate > .bench-split");
    assert.ok(split, "the bench's split");
    const [top, div, bottom] = [...split.children];
    assert.ok(top.matches(".bench-pane") && top.querySelector(".ced.bench-code"), "the editor is in the top pane, the bench's own field class");
    assert.ok(div.matches(".bench-div") && div.getAttribute("role") === "separator" && div.querySelector(".bench-div-pill"), "the bench's divider");
    assert.ok(bottom.matches(".bench-pane") && bottom.firstElementChild.matches('.bench-tabs[role="tablist"]'), "the tab strip heads the bottom pane");
    assert.deepEqual(tabs(host).map((t) => t.textContent), ["entries", "state"]);
});

test("layout: the state list has no CONSOLE row, and WATCH is its first group", async () => {
    const a = member("grants.call"), r = member("run.init");
    withConsole({ members: [a, r], entries: [] }, {});
    const host = await show({ members: [a, r], entries: [] });
    assert.equal(host.querySelector('[data-group="console"]'), null);
    const heads = [...host.querySelectorAll(".rstate-body .rstate-group-head")].map((x) => x.firstChild.textContent.trim());
    assert.deepEqual(heads, ["watch", "grants", "run"]);
});

test("tabs: state when the panel opens with no entries, entries when it opens with some; running an entry selects entries and shows it", async () => {
    V.watches.value = [];
    const r = member("run.init");
    withConsole({ members: [r], entries: [entry(r, 1)] }, { "1 + 1": { expr: "1 + 1", value: 2 } });
    let host = await show({ members: [r], entries: [entry(r, 1)] });
    assert.deepEqual(picked(host), ["state"]);
    assert.ok(host.querySelector('[data-group="run"]'), "the state list is showing");
    assert.equal(host.querySelector(".rstate-console-entry"), null);
    await typeRun(host, "1 + 1");
    assert.deepEqual(picked(host), ["entries"]);
    assert.equal(host.querySelector('[data-group="run"]'), null, "the state list is not");
    assert.match(host.querySelector(".rstate-console-entry").textContent, /1 \+ 1[\s\S]*‹\s*2/);
    host = await show({ members: [r], entries: [entry(r, 1)] });
    assert.deepEqual(picked(host), ["entries"], "a run that has entries opens on them");
});

test("tabs: a clicked tab stays through the next read; running something takes the selection back to entries", async () => {
    V.watches.value = [];
    V.consoleEntries.value = [{ run: "r1", code: "inspector.x", r: { expr: "inspector.x", value: 1 } }];
    const r = member("run.init");
    withConsole({ members: [r], entries: [] }, {});
    const host = await show({ members: [r], entries: [] });
    assert.deepEqual(picked(host), ["entries"]);
    await clickTab(host, "state");
    assert.deepEqual(picked(host), ["state"]);
    await act(async () => { V.addWatch("inspector.y"); });   // a watch added re-reads at once
    assert.deepEqual(picked(host), ["state"], "the read did not move it");
    await typeRun(host, "inspector.z");
    assert.deepEqual(picked(host), ["entries"]);
    V.watches.value = [];
});

test("the editor: Enter runs and is claimed; Shift+Enter is left to be a new line and runs nothing", async () => {
    const sent = withConsole({ members: [], entries: [] }, {});
    const host = await show({ members: [], entries: [] });
    const input = consoleInput(host);
    await act(async () => { input.value = "a.b"; input.dispatchEvent(new win.Event("input", { bubbles: true })); });
    const shift = new win.KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true });
    await act(async () => { input.dispatchEvent(shift); });
    assert.equal(shift.defaultPrevented, false, "the textarea inserts the newline itself");
    assert.deepEqual(sent, []);
    assert.equal(input.value, "a.b");
    const enter = new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    await act(async () => { input.dispatchEvent(enter); });
    assert.equal(enter.defaultPrevented, true);
    assert.deepEqual(sent, [{ run: "r1", console: "a.b" }]);
});

test("the editor: the arrows recall history only from the first or last line; a multi-line entry keeps its caret keys", async () => {
    V.consoleHistory.value = ["old", "one\ntwo"];
    withConsole({ members: [], entries: [] }, {});
    const host = await show({ members: [], entries: [] });
    const input = consoleInput(host);
    const arrow = async (k) => { const e = new win.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }); await act(async () => { input.dispatchEvent(e); }); return e.defaultPrevented; };
    assert.equal(await arrow("ArrowUp"), true);
    assert.equal(input.value, "one\ntwo");
    input.setSelectionRange(5, 5);   // on the last line
    assert.equal(await arrow("ArrowUp"), false, "not on the first line: the caret moves, history does not");
    input.setSelectionRange(1, 1);
    assert.equal(await arrow("ArrowDown"), false, "not on the last line");
    assert.equal(input.value, "one\ntwo");
});

// --- the run button and the run chords, as the bench has them ---

const playButton = (host) => host.querySelector('.rstate .bench-play[aria-label="Run"]');
const typeIn = (host, code) => { const input = consoleInput(host); return act(async () => { input.value = code; input.dispatchEvent(new win.Event("input", { bubbles: true })); }); };
const press = (host, init) => act(async () => { consoleInput(host).dispatchEvent(new win.KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })); });

test("run button: the bench's own, in the header bar beside `as of`, disabled while the input is empty or blank", async () => {
    withConsole({ members: [], entries: [] }, {});
    const host = await show({ members: [], entries: [] });
    const b = playButton(host);
    assert.ok(b, "a button with the bench's class and aria-label Run");
    assert.equal(b.disabled, true, "nothing typed");
    assert.equal(b.parentElement, host.querySelector(".rstate-asof").parentElement, "in the header row, beside `as of`");
    assert.ok(b.compareDocumentPosition(host.querySelector(".rstate-asof")) & 2, "to its right");
    assert.ok(b.querySelector("svg"), "the bench's play icon");
    await typeIn(host, "   ");
    assert.equal(playButton(host).disabled, true, "blank is empty");
    await typeIn(host, "1 + 1");
    assert.equal(playButton(host).disabled, false);
});

test("run button: one click sends exactly one run of what is typed, and clears the line", async () => {
    V.consoleEntries.value = [];
    const sent = withConsole({ members: [], entries: [] }, { "1 + 1": { expr: "1 + 1", value: 2 } });
    const host = await show({ members: [], entries: [] });
    await typeIn(host, "1 + 1");
    await act(async () => { playButton(host).click(); });
    assert.deepEqual(sent, [{ run: "r1", console: "1 + 1" }]);
    assert.equal(consoleInput(host).value, "");
    assert.equal(playButton(host).disabled, true, "empty again");
    assert.equal(V.consoleEntries.value.length, 1);
});

test("run chords: Cmd+Enter and Ctrl+Enter send one each, Enter sends one, Shift+Enter sends none", async () => {
    V.consoleEntries.value = [];
    const sent = withConsole({ members: [], entries: [] }, {});
    const host = await show({ members: [], entries: [] });
    await typeIn(host, "a.b");
    await press(host, { key: "Enter", metaKey: true });
    assert.equal(sent.length, 1, "Cmd+Enter");
    await typeIn(host, "c.d");
    await press(host, { key: "Enter", ctrlKey: true });
    assert.equal(sent.length, 2, "Ctrl+Enter");
    await typeIn(host, "e.f");
    await press(host, { key: "Enter", shiftKey: true });
    assert.equal(sent.length, 2, "Shift+Enter");
    await press(host, { key: "Enter" });
    assert.deepEqual(sent.map((m) => m.console), ["a.b", "c.d", "e.f"], "Enter: one more, of the line Shift+Enter left");
});

test("run chords, with CodeMirror up: the editor is handed `onRun` (else Cmd/Ctrl+Enter is swallowed) and `submit`, and each sends one run", async () => {
    V.consoleEntries.value = [];
    const sent = withConsole({ members: [], entries: [] }, {});
    let options;
    win.__mlCodeEditor = { mount: (_parent, o) => { options = o; return { setValue() {}, getValue: () => "", focus() {}, setLineNumbers() {}, markLine() {}, flashLine: () => false, destroy() {} }; } };
    try {
        const host = await show({ members: [], entries: [] });
        assert.equal(typeof options.onRun, "function");
        assert.equal(typeof options.submit, "function");
        assert.equal(options.language, "javascript");
        await act(async () => { options.onChange("a.b"); });
        await act(async () => { options.onRun(); });
        assert.deepEqual(sent, [{ run: "r1", console: "a.b" }]);
        await act(async () => { options.onChange("c.d"); });
        await act(async () => { options.submit(); });
        assert.deepEqual(sent.map((m) => m.console), ["a.b", "c.d"]);
        assert.ok(host);
    } finally { delete win.__mlCodeEditor; }
});

test("run button: while the console waits for its answer it shows the bench's running state, runs nothing more, and offers no Stop", async () => {
    V.consoleEntries.value = [];
    const sent = [];
    let answer;
    chrome.runtime.sendMessage = (msg, cb) => {
        if (msg.payload.console === undefined) return cb({ data: { ts: 0, members: [], entries: [] } });
        sent.push(msg.payload);
        answer = () => cb({ data: { ts: 0, console: { expr: msg.payload.console, value: 1 } } });
    };
    const host = await show({ members: [], entries: [] });
    await typeIn(host, "slow");
    await act(async () => { playButton(host).click(); });
    await typeIn(host, "next");
    const b = playButton(host);
    assert.ok(b.classList.contains("is-stop"), "the bench's running look");
    assert.equal(b.disabled, true);
    assert.equal(host.querySelector('.rstate .bench-play[aria-label="Stop"]'), null, "no Stop");
    await act(async () => { b.click(); });
    assert.equal(sent.length, 1);
    await act(async () => { answer(); });
    assert.equal(playButton(host).classList.contains("is-stop"), false);
    assert.equal(playButton(host).disabled, false, "answered, and `next` is waiting to be run");
});

// --- completion: the console's source is the shape's, plus the names the text declares ---

/** The editor bundle's own factory, as cm-editor.ts defines it, over the real parser: what a loaded bundle offers the panel. */
async function realFactory() {
    const { highlightJs, declaredNames } = await import("../src/sidebar/code/js-syntax.ts");
    return { mount: () => ({ setValue() {}, getValue: () => "", focus() {}, setLineNumbers() {}, markLine() {}, flashLine: () => false, destroy() {} }), highlight: highlightJs, declaredNames };
}

test("the console's completion: a name the text declares is offered (read by the loaded bundle), and what it holds is not looked up", async () => {
    const shape = { t: "object", keys: { inspector: { t: "object", keys: { run: { t: "object", keys: { init: { t: "number" } } } } } } };
    win.__mlCodeEditor = await realFactory();
    try {
        const text = "for (const t of inspector.run.init.tools) t";
        assert.deepEqual(V.consoleSuggest(text, text.length, shape).map((c) => c.label), ["t"]);
        assert.deepEqual(V.consoleSuggest("const total = 1; to", 19, shape).map((c) => c.label), ["total"]);
        assert.deepEqual(V.consoleSuggest("const total = 1; total.", 23, shape), [], "no shape for a declared name: nothing after its dot");
        assert.deepEqual(V.consoleSuggest("inspector.run.", 14, shape).map((c) => c.label), ["init"], "the shape's completion still works");
        assert.deepEqual(V.consoleSuggest("insp", 4, undefined), [], "before the first read there is no shape, and no name declared");
    } finally { delete win.__mlCodeEditor; }
    assert.deepEqual(V.consoleSuggest("inspector.run.", 14, shape).map((c) => c.label), ["init"], "without the bundle the shape's completion is all there is");
    assert.deepEqual(V.consoleSuggest("const total = 1; to", 19, shape), [], "and no declared names");
});

// --- entries: the echoed line is highlighted from the JavaScript parser's tokens, as text nodes ---

/** An entry's echoed line, drawn with `code` as a finished entry of run r1. */
async function showEcho(code) {
    V.consoleEntries.value = [{ run: "r1", code, r: { expr: code, logs: ["<b>"] } }];
    withConsole({ members: [], entries: [] }, {});
    return show({ members: [], entries: [] });
}
const ECHO = 'for (const t of x) console.log("<b>")';
/** Every node under `line` is a text node or a span holding only text. */
const textAndSpansOnly = (line) => [...line.querySelectorAll("*")].every((n) => n.nodeName === "SPAN" && [...n.childNodes].every((c) => c.nodeType === 3));

test("an echoed line is plain text nodes until the editor bundle has loaded, and stays so when it never does", async () => {
    const host = await showEcho(ECHO);   // no bundle in jsdom: the load fails
    const line = host.querySelector(".rstate-console-text");
    assert.equal(line.textContent, ECHO);
    assert.equal(line.children.length, 0, "no element at all: one text node, no spans, no markup built from the `<b>`");
    assert.ok([...line.childNodes].every((c) => c.nodeType === 3));
    assert.equal(host.querySelector(".rstate-console-code b"), null);
    assert.equal(win.document.querySelector(".hljs-keyword"), null);
});

test("an echoed line is recoloured when the bundle loads, with the text exactly as before and nothing built as markup", async () => {
    chrome.runtime.getURL = (f) => `chrome-extension://x/${f}`;
    try {
        const host = await showEcho(ECHO);
        const line = host.querySelector(".rstate-console-text");
        assert.equal(line.children.length, 0, "plain while the bundle is on its way");
        const script = [...win.document.head.querySelectorAll("script")].find((x) => x.src.endsWith("cm-editor.js"));
        assert.ok(script, "the panel asked for the editor bundle");
        win.__mlCodeEditor = await realFactory();
        await act(async () => { script.onload(); await new Promise((r) => setTimeout(r, 0)); });
        const after = host.querySelector(".rstate-console-text");
        assert.equal(after.textContent, ECHO, "same text");
        assert.ok(after.querySelector(".hljs-keyword"), "a keyword span");
        assert.equal(after.querySelector(".hljs-string").textContent, '"<b>"', "the markup in the string stays text");
        assert.equal(after.querySelector("b"), null);
        assert.ok(textAndSpansOnly(after));
    } finally { delete win.__mlCodeEditor; delete chrome.runtime.getURL; }
});

test("an echoed line drawn after the bundle is already there is coloured at once; odd lines keep every character", async () => {
    win.__mlCodeEditor = await realFactory();
    try {
        for (const code of [ECHO, "inspector.x", 'a = "oops', "  x  +  1 "]) {
            const host = await showEcho(code);
            assert.equal(host.querySelector(".rstate-console-text").textContent, code);
        }
        const host = await showEcho(ECHO);
        assert.ok(host.querySelector(".rstate-console-text .hljs-keyword"));
    } finally { delete win.__mlCodeEditor; }
});

// --- names, errors and completions show hidden characters ---

/** A text that carries a direction override and a zero-width space, the form a marker is drawn in, and the same markers typed as words. */
const badText = (tag) => `${tag}\u202ex\u200bz`;
const shownText = (tag) => `${tag}⟨U+202E⟩x⟨U+200B⟩z`;
const typedText = (tag) => `${tag} ⟨U+202E⟩ ⟨U+200B⟩ end`;
/** `el` draws `tag`'s text with a marker element per character, and neither character. */
function markedText(el, tag) {
    assert.ok(el, `${tag}: drawn`);
    assert.doesNotMatch(el.textContent, /[\u202e\u200b]/, `${tag}: no raw character`);
    assert.ok(el.textContent.includes(shownText(tag)), `${tag}: ${JSON.stringify(el.textContent)}`);
    const marks = [...el.querySelectorAll(".ctl-mark")].map((m) => m.textContent);
    assert.ok(marks.includes("⟨U+202E⟩") && marks.includes("⟨U+200B⟩"), `${tag}: each marker is an element of its own`);
}
/** `el` draws the typed text as words, with no marker element. */
function typedAsIs(el, tag) {
    assert.ok(el, `${tag}: drawn`);
    assert.ok(el.textContent.includes(typedText(tag)), `${tag}: ${JSON.stringify(el.textContent)}`);
    assert.equal(el.querySelector(".ctl-mark"), null, `${tag}: no marker`);
}

/** The watch line with `inspector.` typed, over a shape holding one key of this name and detail; the body gets the line and the row. */
async function offeredRow(key, detail, body) {
    V.watches.value = [];
    const shape = { t: "object", keys: { inspector: { t: "object", keys: { [key]: { t: detail } } } } };
    const dump = { members: [], entries: [], shape };
    withWatches(dump, {});
    const host = await show(dump);
    const input = host.querySelector(".rstate-watch-input");
    await act(async () => { input.value = "inspector."; input.dispatchEvent(new win.Event("input", { bubbles: true })); });
    await body(input, host.querySelector(".rstate-complete-row"));
}

test("a completion row on the watch line shows control and direction characters visibly in its label and its detail", async () => {
    await offeredRow(badText("key"), badText("detail"), (_input, li) => {
        markedText(li.querySelector(".rstate-complete-label"), "key");
        markedText(li.querySelector(".rstate-complete-detail"), "detail");
    });
});

test("taking such a completion row on the watch line inserts the exact key", async () => {
    await offeredRow(badText("key"), "string", async (input, li) => {
        await act(async () => { li.dispatchEvent(new win.MouseEvent("pointerdown", { bubbles: true, cancelable: true })); });
        assert.equal(input.value, `inspector["${badText("key")}"]`);
    });
});

test("a completion row on the watch line draws ordinary words as they are", async () => {
    await offeredRow(typedText("key"), typedText("detail"), (_input, li) => {
        typedAsIs(li.querySelector(".rstate-complete-label"), "key");
        typedAsIs(li.querySelector(".rstate-complete-detail"), "detail");
    });
});

/** A watch the worker refused with `error`; the body gets its error text. */
async function refusedWatch(error, body) {
    V.watches.value = ["inspector.w"];
    withWatches({ members: [], entries: [] }, { "inspector.w": { expr: "inspector.w", error } });
    const host = await show({ members: [], entries: [] });
    await body(watchRow(host, "inspector.w").querySelector(".rstate-watch-err"));
}
/** A console entry that failed with `error` after printing `log`. */
async function failed(error, log) {
    V.watches.value = [];
    V.consoleEntries.value = [{ run: "r1", code: "inspector.c", r: { expr: "inspector.c", error, logs: [log] } }];
    withWatches({ members: [], entries: [] }, {});
    return show({ members: [], entries: [] });
}

test("a watch's error shows control and direction characters visibly", async () => {
    await refusedWatch(badText("watch"), (el) => markedText(el, "watch"));
});

test("a console entry's error shows control and direction characters visibly", async () => {
    const host = await failed(badText("console"), "l");
    markedText(host.querySelector(".rstate-console-entry .rstate-watch-err"), "console");
});

test("a watch's and a console entry's error draw ordinary words as they are", async () => {
    await refusedWatch(typedText("error"), (el) => typedAsIs(el, "error"));
    const host = await failed(typedText("error"), "l");
    typedAsIs(host.querySelector(".rstate-console-entry .rstate-watch-err"), "error");
});

test("a console's printed line keeps its characters as they are", async () => {
    const host = await failed("e", badText("log"));
    const line = host.querySelector(".rstate-console-log");
    assert.ok(line.textContent.includes(badText("log")), JSON.stringify(line.textContent));
    assert.equal(line.querySelector(".ctl-mark"), null);
});

/** One watch of this expression; the body gets its row. */
async function watching(expr, body) {
    V.watches.value = [expr];
    withWatches({ members: [], entries: [] }, {});
    const host = await show({ members: [], entries: [] });
    await body(watchRow(host, expr));
}
/** What the tip of a watch's label draws, rendered on its own. */
function labelTip(el, body) {
    ui.cursorTip.value = null;
    el.querySelector(".rstate-watch-key").dispatchEvent(new win.PointerEvent("pointermove", { bubbles: true, clientX: 5, clientY: 5 }));
    const out = doc.getElementById("tip");
    render(ui.cursorTip.value?.node ?? null, out);
    ui.cursorTip.value = null;
    try { body(out); } finally { render(null, out); }
}

test("a watch's expression label shows control and direction characters visibly", async () => {
    await watching(badText("inspector.a."), (r) => markedText(r.querySelector(".rstate-watch-key"), "inspector.a."));
});

test("the tip of a watch's label shows control and direction characters visibly", async () => {
    await watching(badText("inspector.a."), (r) => labelTip(r, (tip) => markedText(tip, "inspector.a.")));
});

test("a watch's row keeps the exact expression in its address and its buttons' names", async () => {
    const expr = badText("inspector.a.");
    await watching(expr, (r) => {
        assert.equal(r.getAttribute("data-watch"), expr);
        assert.equal(r.querySelector(".rstate-share").getAttribute("aria-label"), `Share ${expr} with the model`);
        assert.equal(r.querySelector(".rstate-unwatch").getAttribute("aria-label"), `Stop watching ${expr}`);
    });
});

test("a watch's label and its tip draw ordinary words as they are", async () => {
    await watching(typedText("inspector.a"), (r) => {
        typedAsIs(r.querySelector(".rstate-watch-key"), "inspector.a");
        labelTip(r, (tip) => typedAsIs(tip, "inspector.a"));
    });
});

// --- the trees mark hidden characters ---

const HID = "a\u202eb\u200bc";
/** The tree in `scope` holds no raw hidden character, folded or open, and has a marker for each. */
async function treeMarks(scope, what) {
    const clean = () => {
        assert.doesNotMatch(scope.textContent, /[\u202e\u200b]/, `${what}: no raw character`);
        assert.ok(scope.querySelector(".ctl-mark"), `${what}: a marker`);
    };
    clean();   // folded: the preview
    await act(async () => { scope.querySelector(".jt-branch").click(); });
    clean();
    assert.ok([...scope.querySelectorAll(".jt-key-text")].some((k) => k.querySelector(".ctl-mark")), `${what}: a key`);
    assert.ok([...scope.querySelectorAll(".jt-string")].some((v) => v.querySelector(".ctl-mark")), `${what}: a string`);
}

test("a member's tree marks hidden characters, and its menu copies them exact", async () => {
    const init = member("run.init");
    const dump = { members: [init], entries: [entry(init, { [HID]: HID })] };
    V.watches.value = [];
    withWatches(dump, {});
    const host = await show(dump);
    await treeMarks(row(host, "run.init"), "member");
    const copied = [];
    const was = navigator.clipboard.writeText;
    navigator.clipboard.writeText = async (s) => { copied.push(s); };
    try {
        const leaf = row(host, "run.init").querySelector(".jt-string").closest(".jt-row");
        leaf.dispatchEvent(new win.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
        await act(async () => { ui.ctxMenu.value.items.find((i) => i.label === "Copy value").run(); });
        assert.deepEqual(copied, [HID]);
    } finally { navigator.clipboard.writeText = was; ui.ctxMenu.value = null; }
});

test("a watch's tree marks hidden characters: a JS value, one match, and several matches", async () => {
    V.watches.value = ["inspector.v", "inspector.one", "inspector.many"];
    const value = { [HID]: HID };
    withWatches({ members: [], entries: [] }, {
        "inspector.v": { expr: "inspector.v", value },
        "inspector.one": { expr: "inspector.one", nodes: [{ path: "$['inspector']['one']", value }] },
        "inspector.many": { expr: "inspector.many", nodes: [{ path: "$['inspector']['a']", value: { [HID]: HID } }, { path: "$['inspector']['b']", value: 2 }] },
    });
    const host = await show({ members: [], entries: [] });
    await treeMarks(watchRow(host, "inspector.v"), "a JS value");
    await treeMarks(watchRow(host, "inspector.one"), "one match");
    const many = watchRow(host, "inspector.many");
    assert.ok(many.querySelector(".jt-preview"), "several: folded");
    await act(async () => { many.querySelector(".jt-branch").click(); });
    await treeMarks(many.querySelectorAll(".jt-node")[1], "several matches");
    V.watches.value = [];
});

// --- the text size: the bench's, by its own rule ---

const css = async (f) => (await import("node:fs")).readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
const rule = (text, sel) => text.split("\n").find((l) => l.startsWith(sel));

test("font size: the panel takes the bench's base through the bench's own chat rule, and its rows the editor's size", async () => {
    const chat = await css("chat/chat.css"), side = await css("sidebar/sidebar.css"), cm = await css("sidebar/cm-editor.ts");
    // On the chat page the bench's base is `--code-fs / .88`; the panel is on that one rule, not on a figure of its own.
    const bench = chat.match(/^(\.chat-dock [^{]*\.bench[^{]*)\{ font-size: (calc\(var\(--code-fs\) \/ \.88\)); \}/m);
    assert.ok(bench, "the bench's rule");
    assert.ok(bench[1].split(",").map((x) => x.trim()).includes(".chat-dock .rstate"), "the Run state panel is in that rule");
    // Elsewhere the base is the panel's own, as the bench's (`.bench` sets none): 1em, not the 0.92em it had.
    assert.match(rule(side, ".rstate {"), /font-size: 1em;/);
    // A row is the editor's own size, which the bench's editor sets in CodeMirror's theme.
    const editor = cm.match(/fontSize: "([\d.]+em)"/)[1];
    assert.equal(rule(side, ".rstate .jt-row {").match(/font-size: ([\d.]+em)/)[1], editor);
});
