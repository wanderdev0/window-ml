// crash-surface-chat.test.mjs — the chat page's and the phone's half of "the page in a run's tab crashed": the offer read
// from the session's row (`crashOffer`, `hostServices`), the line drawn under the run and cleared with the row, and the
// Reload only where this browser's worker holds the tab. The panels' half is tests/crash-surface-panel.test.mjs.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
const require_ = createRequire(import.meta.url);

let h, render, doc, N, services, ext, CO, HS, signal;
before(async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://extension.test/" });
    doc = dom.window.document;
    globalThis.window = dom.window; globalThis.document = doc; globalThis.Node = dom.window.Node;
    globalThis.requestAnimationFrame = (f) => setTimeout(f, 0);
    globalThis.cancelAnimationFrame = (i) => clearTimeout(i);
    globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {}, key: () => null, length: 0 };
    globalThis.chrome = { storage: { sync: {}, local: {}, session: {} }, runtime: { sendMessage: (_m, cb) => cb?.({ error: "no worker in this test" }) } };
    ({ h, render } = require_("preact"));
    ({ signal } = require_("@preact/signals"));
    N = await import("../src/sidebar/transcript/crash-note.tsx");
    CO = await import("../src/chat/crash-offer.ts");
    HS = await import("../src/chat/host-services.ts");
    services = await import("../src/sidebar/services.ts");
    ext = (await import("../src/sidebar/services-ext.ts")).extensionServices;
});
after(() => { render(null, root()); services.installServices(ext); });

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const root = () => doc.getElementById("root");
/** The few members of a ChatStore hostServices reads for the crash offer: the index, and no runtimes. */
const storeWith = (rows) => ({ index: signal(new Map(rows)), runtimes: signal([]), host: { self: null }, send: async () => ({ ok: false, error: { code: "x" } }) });
const KEY = "browser-1:cr1";

// --- crashOffer: every row shape, on both kinds of page ---

const SHAPES = [
    ["no crashed field", {}, null, null],
    ["crashed: { tabId }", { crashed: { tabId: 4 } }, { reload: true }, { reload: false }],
    ["crashed: true (a row the hub carries)", { crashed: true }, { reload: false }, { reload: false }],
    ["crashed: { tabId } with a non-integer tab", { crashed: { tabId: 1.5 } }, { reload: false }, { reload: false }],
];
for (const [name, row, local, hub] of SHAPES) {
    test(`crashOffer on ${name}: this browser's page ${JSON.stringify(local)}, a hub-hosted page ${JSON.stringify(hub)}`, () => {
        assert.deepEqual(CO.crashOffer(row, false), local);
        assert.deepEqual(CO.crashOffer(row, true), hub);
    });
}

// --- hostServices: the offer from the row, Reload only with the entry's reloadCrashed ---

test("hostServices.crashOffer reads the row; Reload is offered only when the entry can reload (the extension's chat page)", () => {
    const rows = [[KEY, { crashed: { tabId: 4 } }], ["hub-rt:cr2", { crashed: true }], ["browser-1:cr3", {}]];
    const extPage = HS.hostServices(storeWith(rows), {}, { crashReload: { here: (rt) => rt === "browser-1", send: async () => ({ ok: true }) } });
    assert.deepEqual(extPage.crashOffer(KEY), { reload: true });
    assert.deepEqual(extPage.crashOffer("hub-rt:cr2"), { reload: false });
    assert.equal(extPage.crashOffer("browser-1:cr3"), null);
    assert.equal(extPage.crashOffer("browser-1:nope"), null, "no row, no offer");
    const phone = HS.hostServices(storeWith(rows), {});
    assert.deepEqual(phone.crashOffer(KEY), { reload: false }, "the phone and the web build have no tab here to reload");
    assert.equal(phone.reloadCrashed, undefined);
});

test("a row naming a tab on a runtime that is not this browser's worker offers no Reload, and a Reload for it sends nothing", async () => {
    const sent = [];
    const svc = HS.hostServices(storeWith([["other-rt:cr4", { crashed: { tabId: 4 } }]]), {}, { crashReload: { here: (rt) => rt === "browser-1", send: async (h) => { sent.push(h); return { ok: true }; } } });
    assert.deepEqual(svc.crashOffer("other-rt:cr4"), { reload: false });
    assert.deepEqual(await svc.reloadCrashed("other-rt:cr4"), { error: CO.CRASH_NOT_RELOADED });
    assert.deepEqual(await svc.reloadCrashed("nokey"), { error: CO.CRASH_NOT_RELOADED });
    assert.deepEqual(sent, []);
});

test("hostServices.reloadCrashed hands the entry the bare hash of a local runtime's key, split on the LAST colon", async () => {
    const calls = [];
    const svc = HS.hostServices(storeWith([]), {}, { crashReload: { here: (rt) => rt === "acct:browser-1", send: async (hash) => { calls.push(hash); return { ok: true }; } } });
    assert.deepEqual(await svc.reloadCrashed("acct:browser-1:abc"), { ok: true });
    assert.deepEqual(calls, ["abc"]);
});

// --- the line on a chat surface ---

/** The extension chat page's readings, as chat-ext.tsx builds them: `browser-1` is this browser's worker. */
const extReadings = (send = async () => ({ ok: true })) => ({ crashReload: { here: (rt) => rt === "browser-1", send } });
const mountChat = (store, readings) => {
    services.installServices(HS.hostServices(store, {}, readings));
    render(null, root());
    render(h(N.CrashedTurnEnd, { s: { hash: KEY } }), root());
};

test("the chat page draws the chat line and Reload page under a crashed row of this browser; no panel hint", () => {
    mountChat(storeWith([[KEY, { crashed: { tabId: 4 } }]]), extReadings());
    const note = root().querySelector("[data-crash]");
    assert.ok(note);
    assert.equal(note.querySelector(".arun-cut").textContent, N.CHAT_CRASH_LINE);
    assert.equal(note.querySelector("button")?.textContent, N.CRASH_RELOAD);
    sameNode(note.querySelector(".arun-note"), null, "the card's Move session hint is the panels' way on, not the chat page's");
    assert.ok(!note.textContent.includes(N.CRASH_LINE), "the chat page does not speak as the tab");
});

test("a hub-hosted page (the phone, the web build) draws the line with no Reload", () => {
    mountChat(storeWith([[KEY, { crashed: true }]]));
    const note = root().querySelector("[data-crash]");
    assert.equal(note.querySelector(".arun-cut").textContent, N.CHAT_CRASH_LINE);
    sameNode(note.querySelector("button"), null);
});

test("the extension's chat page draws no Reload for a hub runtime's crashed row, nor for a tab row of a runtime not this browser's", () => {
    mountChat(storeWith([[KEY, { crashed: true }]]), extReadings());
    assert.ok(root().querySelector("[data-crash]"));
    sameNode(root().querySelector("[data-crash] button"), null);
    services.installServices(HS.hostServices(storeWith([["other-rt:cr1", { crashed: { tabId: 4 } }]]), {}, extReadings()));
    render(null, root());
    render(h(N.CrashedTurnEnd, { s: { hash: "other-rt:cr1" } }), root());
    assert.ok(root().querySelector("[data-crash]"));
    sameNode(root().querySelector("[data-crash] button"), null);
});

test("the line comes and goes with the row's crashed field", async () => {
    const store = storeWith([[KEY, {}]]);
    mountChat(store, extReadings());
    sameNode(root().querySelector("[data-crash]"), null);
    store.index.value = new Map([[KEY, { crashed: { tabId: 4 } }]]); await tick();
    assert.ok(root().querySelector("[data-crash]"), "drawn when the row gains it");
    store.index.value = new Map([[KEY, {}]]); await tick();
    sameNode(root().querySelector("[data-crash]"), null, "gone when the row clears");
});

test("the chat page's Reload sends RELOAD_CRASHED for that one session's bare hash, and shows the worker's error as text", async () => {
    const msgs = []; let answer;
    globalThis.chrome.runtime.sendMessage = (m, cb) => { msgs.push(m); answer = cb; };
    const { askReloadCrashed } = await import("../src/sidebar/services-ext.ts");
    mountChat(storeWith([[KEY, { crashed: { tabId: 4 } }], ["browser-1:other", { crashed: { tabId: 5 } }]]), extReadings(askReloadCrashed));
    const btn = () => root().querySelector("[data-crash] button");
    btn().click(); await tick();
    assert.deepEqual(msgs, [{ type: "RELOAD_CRASHED", payload: { session: "cr1" } }]);
    assert.equal(btn().disabled, true);
    answer({ error: "No tab <b>x</b>" }); await tick();
    assert.equal(root().querySelector(".arun-crash-err").textContent, "No tab <b>x</b>");
    sameNode(root().querySelector(".arun-crash-err b"), null);
    globalThis.chrome.runtime.sendMessage = (_m, cb) => cb?.({ error: "no worker in this test" });
});

// --- the upgrade: a row stored before the field existed ---

test("an old stored row (written before `crashed` existed) draws no line on the chat page or the phone", () => {
    // What a row looked like before the field: kind, title, page and status, no `crashed` key at all.
    const OLD_ROW = { id: { runtime: "browser-1", hash: "cr1" }, kind: "agent", title: "Summarise this page", status: "done", saved: true, page: { url: "https://site.example/", tabId: 4 }, updatedAt: 1765000000000 };
    for (const readings of [extReadings(), {}]) {
        mountChat(storeWith([[KEY, OLD_ROW]]), readings);
        sameNode(root().querySelector("[data-crash]"), null);
    }
});

test("a panel's services (no crashOffer) keep the panel path: nothing without the worker's report on this tab", () => {
    services.installServices(ext);
    render(null, root());
    render(h(N.CrashedTurnEnd, { s: { hash: "cr9" } }), root());
    sameNode(root().querySelector("[data-crash]"), null);
});
