// crash-surface-panel.test.mjs — the panel's half of "the page in a run's tab crashed": the reducer's `crashed` field
// (agent-crashed, worker-only), the note drawn under the run only on the tab that crashed, its words, and its Reload button.
// What the worker does is tests/crash-ends-turn*.mjs.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
const require_ = createRequire(import.meta.url);

let h, render, doc, R, S, N, L, services, ext, EA, composer;
before(async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://extension.test/" });
    doc = dom.window.document;
    globalThis.window = dom.window; globalThis.document = doc; globalThis.Node = dom.window.Node;
    globalThis.requestAnimationFrame = (f) => setTimeout(f, 0);
    globalThis.cancelAnimationFrame = (i) => clearTimeout(i);
    globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {}, key: () => null, length: 0 };
    globalThis.chrome = { storage: { sync: {}, local: {}, session: {} }, runtime: { sendMessage: (_m, cb) => cb?.({ error: "no worker in this test" }) } };
    ({ h, render } = require_("preact"));
    R = await import("../src/sidebar/debug-reducer.ts");
    S = await import("../src/sidebar/store.ts");
    N = await import("../src/sidebar/transcript/crash-note.tsx");
    L = await import("../src/sidebar/card/move-label.ts");
    EA = await import("../src/event-admission.ts");
    services = await import("../src/sidebar/services.ts");
    ext = (await import("../src/sidebar/services-ext.ts")).extensionServices;
    composer = await import("../src/sidebar/card/card-composer.tsx");
});
after(() => services.installServices(ext));

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const root = () => doc.getElementById("root");
const start = (hash) => ({ kind: "agent", id: hash, ts: 1000, save: true, session: { hash, turn: 0 }, task: "t", model: "m", maxSteps: 5, config: {} });
const step = (hash) => ({ kind: "agent-step", id: hash, ts: 1100, save: true, session: { hash, turn: 0 }, step: 1, seq: 1, tool: "exec", pending: true });
const resumed = (hash) => ({ kind: "session-resumed", id: "r1", ts: 1200, session: { hash, turn: 0 }, afterMs: 5, dropped: 0 });
const crashed = (hash, on, tabId) => ({ kind: "agent-crashed", id: hash, ts: 1050, session: { hash, turn: 0 }, crashed: on, ...(tabId !== undefined ? { tabId } : {}) });
const fresh = (hash) => { R.forgetSessionReduced(hash); R.onDebug(start(hash)); return S.sessionMap.get(hash); };

// --- the reducer: set by the worker's report, cleared by its all-clear ---

test("agent-crashed crashed:true sets {tabId}; crashed:false removes it", () => {
    const s = fresh("cr1");
    R.onDebug(crashed("cr1", true, 7));
    assert.deepEqual(s.crashed, { tabId: 7 });
    R.onDebug(crashed("cr1", false));
    assert.equal("crashed" in s, false);
});

// --- cleared by the run going again, and only for its own session ---

for (const [name, ev] of [["agent", start], ["agent-step", step], ["session-resumed", resumed]]) {
    test(`a later ${name} event of the session clears it; one of another session does not`, () => {
        const a = fresh(`cl-${name}`.slice(0, 16)), b = fresh(`ot-${name}`.slice(0, 16));
        R.onDebug(crashed(a.hash, true, 3)); R.onDebug(crashed(b.hash, true, 3));
        R.onDebug(ev(b.hash));
        assert.deepEqual(a.crashed, { tabId: 3 }, "the other session's event left it");
        assert.equal(b.crashed, undefined);
        R.onDebug(ev(a.hash));
        assert.equal(a.crashed, undefined);
    });
}

// --- a page can never write it ---

test("a page-claimed agent-crashed is refused on every claim (shell and worker ask this before the reducer sees an event)", () => {
    for (const claim of ["owns", "hosts", "none", undefined]) assert.equal(EA.pageMayWrite("agent-crashed", claim), false, String(claim));
    assert.equal(EA.WORKER_ONLY_KINDS.has("agent-crashed"), true);
});

// --- the note: drawn on the tab that crashed only ---

const mount = (s, tab) => { S.hostTabId.value = tab; render(null, root()); render(h(N.CrashedTurnEnd, { s }), root()); };

test("drawn when the crash names this surface's own tab; not when it names another tab", () => {
    const s = fresh("cr2");
    R.onDebug(crashed("cr2", true, 5));
    mount(s, 5);
    assert.equal(root().querySelector("[data-crash]")?.textContent.includes("This tab's page crashed, so the turn ended."), true);
    mount(s, 9);   // the side panel is viewing tab 9; tab 5 crashed
    sameNode(root().querySelector("[data-crash]"), null);
    mount(s, null);
    sameNode(root().querySelector("[data-crash]"), null);
    mount(fresh("cr3"), 5);   // no crash on the session
    sameNode(root().querySelector("[data-crash]"), null);
});

// --- the words ---

test("the hint quotes MOVE_SESSION_LABEL, and the card's tab says the same", async () => {
    services.installServices(ext);
    mount({ hash: "cr4", crashed: { tabId: 1 } }, 1);
    assert.ok(root().textContent.includes(`"${L.MOVE_SESSION_LABEL}"`));
    assert.ok(root().textContent.includes('To continue on another tab, open that tab and choose "Move session" on the window.ml card there.'));
    assert.equal(root().querySelector("button").textContent, "Reload page");
    services.installServices({ ...ext, bringHere: async () => ({ ok: true }) });
    render(null, root());
    render(h(composer.ComposerCard, {}), root());
    await tick();
    assert.equal(root().querySelector(".card-mode-bring")?.textContent, L.MOVE_SESSION_LABEL);
});

// --- Reload ---

test("Reload calls services().reloadCrashed with the session hash, is disabled while pending, and shows the worker's error text", async () => {
    const calls = []; let release;
    services.installServices({ ...ext, reloadCrashed: (hash) => { calls.push(hash); return new Promise((r) => { release = r; }); } });
    mount({ hash: "cr5", crashed: { tabId: 1 } }, 1);
    const btn = () => root().querySelector("button");
    btn().click(); await tick();
    assert.deepEqual(calls, ["cr5"]);
    assert.equal(btn().disabled, true);
    release({ error: "No tab to reload <b>x</b>" }); await tick();
    assert.equal(btn().disabled, false);
    assert.equal(root().querySelector(".arun-crash-err").textContent, "No tab to reload <b>x</b>");
    sameNode(root().querySelector(".arun-crash-err b"), null, "plain text, not markup");
});
